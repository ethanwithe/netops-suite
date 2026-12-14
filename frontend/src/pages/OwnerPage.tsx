import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { apiErrorMessage } from "../api/client";
import Spinner from "../components/Spinner";

interface Tenant {
  id: string; name: string; active: boolean; notes: string; license_until: string; days_left: number | null; problem: string;
  features: string[] | null; retention_days: number; theme: { primary?: string; accent?: string; header_color?: string; header_text?: string; footer_text?: string; drive_folder?: string; menu?: { label: string; url: string }[] }; users: number; clients: number;
}
interface Dash { contratas: number; activas: number; vencidas: number; por_vencer: number; usuarios: number; clientes: number; conectados_24h: number; actividad_24h: number; tenants: Tenant[] }
interface Feat { key: string; label: string }
interface TUser { id: string; username: string; role: string; full_name: string; active: boolean; clients: number; last_login: string; access_problem: string }
interface OReq { id: string; tenant: string; from_name: string; kind: string; days: number; message: string; created_at: string }
interface Act { id: string; username: string; action: string; detail: string; at: string }

const UNITS: [string, string][] = [["hours", "horas"], ["days", "días"], ["months", "meses"], ["years", "años"]];
const fmt = (iso: string) => (iso ? new Date(iso).toLocaleString() : "Sin vencimiento");

function Stat({ l, v, tone }: { l: string; v: number; tone?: string }) {
  return <div className="card !py-3 text-center"><div className={`text-2xl font-bold ${tone || ""}`}>{v}</div><div className="text-xs text-slate-500">{l}</div></div>;
}

function License({ t, onDone }: { t: Tenant; onDone: () => void }) {
  const [amount, setAmount] = useState("30");
  const [unit, setUnit] = useState("days");
  const [mode, setMode] = useState("extend");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const go = async () => {
    setBusy(true); setErr("");
    try { await api.post(`/owner/tenants/${t.id}/license`, { amount: Math.max(1, parseInt(amount) || 1), unit, mode }); onDone(); }
    catch (e) { setErr(apiErrorMessage(e, "No se pudo cambiar la licencia.")); } finally { setBusy(false); }
  };
  const none = async () => { setBusy(true); try { await api.delete(`/owner/tenants/${t.id}/license`); onDone(); } finally { setBusy(false); } };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <input className="input w-20" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
      <select className="input w-24" value={unit} onChange={(e) => setUnit(e.target.value)}>{UNITS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <select className="input w-40" value={mode} onChange={(e) => setMode(e.target.value)}>
        <option value="extend">Sumar al vencimiento</option><option value="from_now">Contar desde ahora</option>
      </select>
      <button className="btn-primary text-xs" disabled={busy} onClick={() => void go()}>{busy ? <span className="inline-flex items-center gap-1"><Spinner />Aplicando…</span> : "Aplicar licencia"}</button>
      <button className="btn-secondary text-xs" disabled={busy} onClick={() => void none()}>Sin vencimiento</button>
      {err && <span className="text-red-600">{err}</span>}
    </div>
  );
}

function TenantForm({ t, feats, onClose, onSaved }: { t: Tenant | null; feats: Feat[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(t?.name || "");
  const [active, setActive] = useState(t?.active ?? true);
  const [all, setAll] = useState(t ? t.features === null : true);
  const [sel, setSel] = useState<string[]>(t?.features || feats.map((f) => f.key));
  const [ret, setRet] = useState(String(t?.retention_days ?? 0));
  const [primary, setPrimary] = useState(t?.theme?.primary || "");
  const [accent, setAccent] = useState(t?.theme?.accent || "");
  const [notes, setNotes] = useState(t?.notes || "");
  const [hcolor, setHcolor] = useState(t?.theme?.header_color || "");
  const [htext, setHtext] = useState(t?.theme?.header_text || "");
  const [ftext, setFtext] = useState(t?.theme?.footer_text || "");
  const [dfolder, setDfolder] = useState(t?.theme?.drive_folder || "");
  const [menu, setMenu] = useState<{ label: string; url: string }[]>(t?.theme?.menu || []);
  const [amount, setAmount] = useState("30");
  const [unit, setUnit] = useState("days");
  const [noLic, setNoLic] = useState(false);
  const [au, setAu] = useState(""); const [ap, setAp] = useState(""); const [an, setAn] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr("");
    const theme: Record<string, string> = {};
    if (primary) theme.primary = primary;
    if (accent) theme.accent = accent;
    if (hcolor) theme.header_color = hcolor;
    if (htext) theme.header_text = htext;
    if (ftext) theme.footer_text = ftext;
    if (dfolder) theme.drive_folder = dfolder;
    const body: Record<string, unknown> = { name, active, features: all ? null : sel, retention_days: parseInt(ret) || 0, theme, notes, menu: menu.filter((m) => m.label.trim() && m.url.trim()) };
    if (!t) {
      if (!noLic) body.license = { amount: Math.max(1, parseInt(amount) || 1), unit };
      if (au) { body.admin_username = au; body.admin_password = ap; body.admin_name = an; }
    }
    try {
      if (t) await api.put(`/owner/tenants/${t.id}`, body); else await api.post("/owner/tenants", body);
      onSaved();
    } catch (e) { setErr(apiErrorMessage(e, "No se pudo guardar.")); } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="card max-h-[90vh] w-full max-w-xl space-y-3 overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="text-base font-semibold">{t ? "Editar contrata" : "Nueva contrata"}</div>
        <label className="block text-sm">Nombre<input className="input mt-1" value={name} onChange={(e) => setName(e.target.value)} /></label>
        {!t && (
          <div className="rounded border border-slate-200 p-2 text-sm">
            <div className="mb-1 font-medium">Licencia de uso</div>
            <div className="flex flex-wrap items-center gap-2">
              <input className="input w-20" disabled={noLic} value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
              <select className="input w-28" disabled={noLic} value={unit} onChange={(e) => setUnit(e.target.value)}>{UNITS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={noLic} onChange={(e) => setNoLic(e.target.checked)} />Sin vencimiento</label>
            </div>
          </div>
        )}
        <div className="rounded border border-slate-200 p-2 text-sm">
          <label className="mb-1 flex items-center gap-1.5 font-medium"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Todas las funciones</label>
          {!all && <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">{feats.map((f) => (
            <label key={f.key} className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={sel.includes(f.key)} onChange={(e) => setSel((p) => e.target.checked ? [...p, f.key] : p.filter((x) => x !== f.key))} />{f.label}</label>
          ))}</div>}
        </div>
        <label className="block text-sm">Guardar datos por (días, 0 = siempre)
          <input className="input mt-1 w-28" value={ret} onChange={(e) => setRet(e.target.value.replace(/\D/g, ""))} />
        </label>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2">Color principal<input type="color" value={primary || "#1d5fd0"} onChange={(e) => setPrimary(e.target.value)} />
            {primary && <button className="text-xs text-slate-500 underline" onClick={() => setPrimary("")}>quitar</button>}</label>
          <label className="flex items-center gap-2">Color de acento<input type="color" value={accent || "#38d0f7"} onChange={(e) => setAccent(e.target.value)} />
            {accent && <button className="text-xs text-slate-500 underline" onClick={() => setAccent("")}>quitar</button>}</label>
        </div>
        <div className="space-y-2 rounded border border-slate-200 p-2 text-sm">
          <div className="font-medium">Documentos y archivos de esta contrata</div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs">Color del título (PDF/Word)<input type="color" value={hcolor || "#2f5496"} onChange={(e) => setHcolor(e.target.value)} />{hcolor && <button className="underline" onClick={() => setHcolor("")}>quitar</button>}</label>
          </div>
          <input className="input" placeholder="Línea extra bajo el título (ej. nombre de la empresa)" value={htext} onChange={(e) => setHtext(e.target.value)} />
          <input className="input" placeholder="Texto de pie de página" value={ftext} onChange={(e) => setFtext(e.target.value)} />
          <input className="input" placeholder="Carpeta de cliente en Archivos (por defecto: SOT {sot} CID {cid} {cliente})" value={dfolder} onChange={(e) => setDfolder(e.target.value)} />
          <p className="text-[11px] text-slate-500">Datos para la carpeta: {"{sot} {cid} {cliente} {proyecto} {fecha}"}. Lo que falte se omite.</p>
        </div>
        <div className="space-y-1 rounded border border-slate-200 p-2 text-sm">
          <div className="font-medium">Ventanas extra del menú (enlaces https)</div>
          {menu.map((m, i) => (
            <div key={i} className="flex gap-2">
              <input className="input w-40" placeholder="Nombre" value={m.label} onChange={(e) => setMenu((p) => p.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
              <input className="input flex-1" placeholder="https://…" value={m.url} onChange={(e) => setMenu((p) => p.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} />
              <button className="text-red-500" onClick={() => setMenu((p) => p.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          {menu.length < 10 && <button className="btn-secondary text-xs" onClick={() => setMenu((p) => [...p, { label: "", url: "" }])}>Agregar ventana</button>}
        </div>
        {!t && (
          <div className="rounded border border-slate-200 p-2 text-sm">
            <div className="mb-1 font-medium">Primer superadministrador (opcional)</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input className="input" placeholder="usuario" value={au} onChange={(e) => setAu(e.target.value)} />
              <input className="input" type="password" placeholder="contraseña (8+)" value={ap} onChange={(e) => setAp(e.target.value)} />
              <input className="input" placeholder="nombre" value={an} onChange={(e) => setAn(e.target.value)} />
            </div>
            <p className="mt-1 text-[11px] text-slate-500">Deberá cambiar la contraseña al entrar.</p>
          </div>
        )}
        <label className="block text-sm">Notas<textarea className="input mt-1" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        {t && <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />Contrata activa (al suspenderla se cierran las sesiones)</label>}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>Cancelar</button>
          <button className="btn-primary" disabled={busy || name.trim().length < 2} onClick={() => void save()}>{busy ? <span className="inline-flex items-center gap-2"><Spinner />Guardando…</span> : "Guardar"}</button>
        </div>
      </div>
    </div>
  );
}

function Detail({ t, onChanged }: { t: Tenant; onChanged: () => void }) {
  const [users, setUsers] = useState<TUser[]>([]);
  const [act, setAct] = useState<Act[]>([]);
  const [nu, setNu] = useState({ username: "", password: "", role: "admin", full_name: "" });
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    const [u, a] = await Promise.all([api.get<TUser[]>(`/owner/tenants/${t.id}/users`), api.get<Act[]>(`/owner/tenants/${t.id}/activity`, { params: { limit: 30 } })]);
    setUsers(u.data); setAct(a.data);
  }, [t.id]);
  useEffect(() => { void load(); }, [load]);
  const add = async () => {
    setMsg("");
    try { await api.post(`/owner/tenants/${t.id}/users`, nu); setNu({ username: "", password: "", role: "admin", full_name: "" }); await load(); onChanged(); }
    catch (e) { setMsg(apiErrorMessage(e, "No se pudo crear el usuario.")); }
  };
  const reset = async (u: TUser) => {
    const pw = window.prompt(`Nueva contraseña para ${u.username} (8+ caracteres; deberá cambiarla al entrar):`);
    if (!pw) return;
    try { await api.post(`/owner/tenants/${t.id}/users/${u.id}/password`, { password: pw }); setMsg("Contraseña restablecida."); }
    catch (e) { setMsg(apiErrorMessage(e, "No se pudo restablecer.")); }
  };
  const setActive = async (u: TUser, active: boolean) => {
    try { await api.post(`/owner/tenants/${t.id}/users/${u.id}/active`, { active }); await load(); onChanged(); }
    catch (e) { setMsg(apiErrorMessage(e, "No se pudo cambiar el estado.")); }
  };
  const logoutUser = async (u: TUser) => {
    try { await api.post(`/owner/tenants/${t.id}/users/${u.id}/logout`); setMsg(`Sesiones de ${u.username} cerradas.`); } catch (e) { setMsg(apiErrorMessage(e, "No se pudo cerrar.")); }
  };
  const setRole = async (u: TUser, role: string) => {
    if (role === u.role) return;
    if (!window.confirm(`¿Cambiar a ${u.username} de ${u.role} a ${role}?`)) { await load(); return; }
    try { await api.post(`/owner/tenants/${t.id}/users/${u.id}/role`, { role }); setMsg(`${u.username} ahora es ${role}.`); await load(); onChanged(); }
    catch (e) { setMsg(apiErrorMessage(e, "No se pudo cambiar el rol.")); await load(); }
  };
  const delTenant = async () => {
    const typed = window.prompt(`Vas a ELIMINAR la contrata «${t.name}» y todos sus usuarios.\nPara confirmar escribe su nombre exacto:`);
    if (typed === null) return;
    try {
      await api.delete(`/owner/tenants/${t.id}`, { data: { confirm: typed, with_data: false } });
      onChanged();
    } catch (e) {
      const m = apiErrorMessage(e, "No se pudo eliminar.");
      if (/cliente\(s\)/.test(m) && window.confirm(`${m}\n\n¿Borrar TAMBIÉN todos sus clientes y su trabajo guardado? No se puede deshacer.`)) {
        try { await api.delete(`/owner/tenants/${t.id}`, { data: { confirm: typed, with_data: true } }); onChanged(); }
        catch (e2) { setMsg(apiErrorMessage(e2, "No se pudo eliminar.")); }
      } else setMsg(m);
    }
  };
  const logoutAll = async () => {
    if (!window.confirm(`¿Cerrar las sesiones de todos los usuarios de ${t.name}? Tendrán que iniciar sesión otra vez.`)) return;
    try { const r = await api.post<{ users: number }>(`/owner/tenants/${t.id}/logout-all`); setMsg(`Sesiones cerradas (${r.data.users} usuarios).`); } catch (e) { setMsg(apiErrorMessage(e, "No se pudo cerrar.")); }
  };
  return (
    <div className="space-y-3 border-t border-slate-200 pt-3">
      <License t={t} onDone={onChanged} />
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button className="btn-secondary text-xs" onClick={() => void logoutAll()}>Cerrar sesiones de toda la contrata</button>
        <button className="text-xs text-red-600 hover:underline" onClick={() => void delTenant()}>Eliminar contrata…</button>
        {msg && <span className="text-slate-600">{msg}</span>}
      </div>
      <div>
        <div className="mb-1 text-sm font-semibold">Usuarios de esta contrata</div>
        <table className="w-full text-xs">
          <thead><tr className="text-left text-slate-500"><th>Usuario</th><th>Rol</th><th>Clientes</th><th>Último acceso</th><th>Estado</th><th /></tr></thead>
          <tbody>{users.map((u) => (
            <tr key={u.id} className="border-t border-slate-100">
              <td>{u.username}{u.full_name ? ` · ${u.full_name}` : ""}</td>
              <td><select className="input !w-28 !py-0.5 text-xs" value={u.role} onChange={(e) => void setRole(u, e.target.value)}>
                <option value="superadmin">Superadmin</option><option value="admin">Admin</option><option value="user">Usuario</option>
              </select></td><td>{u.clients}</td>
              <td>{u.last_login ? new Date(u.last_login).toLocaleString() : "nunca"}</td>
              <td className={u.active ? "text-emerald-600" : "text-red-600"}>{u.active ? "Activo" : "Desactivado"}</td>
              <td className="space-x-2 whitespace-nowrap text-right">
                <button className="text-brand-600 hover:underline" onClick={() => void setActive(u, !u.active)}>{u.active ? "Desactivar" : "Activar"}</button>
                <button className="text-brand-600 hover:underline" onClick={() => void logoutUser(u)}>Cerrar sesión</button>
                <button className="text-brand-600 hover:underline" onClick={() => void reset(u)}>Restablecer clave</button>
              </td>
            </tr>))}</tbody>
        </table>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <input className="input w-32" placeholder="usuario" value={nu.username} onChange={(e) => setNu({ ...nu, username: e.target.value })} />
          <input className="input w-32" type="password" placeholder="contraseña (8+)" value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} />
          <input className="input w-36" placeholder="nombre" value={nu.full_name} onChange={(e) => setNu({ ...nu, full_name: e.target.value })} />
          <select className="input w-32" value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value })}>
            <option value="superadmin">Superadmin</option><option value="admin">Admin</option><option value="user">Usuario</option>
          </select>
          <button className="btn-secondary text-xs" onClick={() => void add()}>Crear usuario</button>
        </div>
      </div>
      <div>
        <div className="mb-1 text-sm font-semibold">Actividad reciente</div>
        {!act.length && <p className="text-xs text-slate-400">Sin actividad.</p>}
        <ul className="max-h-40 overflow-y-auto text-xs">{act.map((a) => <li key={a.id} className="border-t border-slate-100 py-0.5">{new Date(a.at).toLocaleString()} · {a.username} · {a.action} {a.detail}</li>)}</ul>
      </div>
    </div>
  );
}

/** Panel del dueño de la aplicación: contratas, licencias, funciones, guardado de datos y colores. */
function Requests({ onDone }: { onDone: () => void }) {
  const [rows, setRows] = useState<OReq[]>([]);
  const load = useCallback(async () => { setRows((await api.get<OReq[]>("/owner/requests")).data); }, []);
  useEffect(() => { void load().catch(() => undefined); }, [load]);
  const go = async (r: OReq, action: "approve" | "reject") => {
    let days: number | undefined;
    if (action === "approve" && r.kind === "retention") {
      const v = window.prompt(`Días a sumar para ${r.tenant} (pidió ${r.days}):`, String(r.days));
      if (v === null) return;
      days = Math.max(0, parseInt(v) || 0);
    }
    await api.post(`/owner/requests/${r.id}/decide`, { action, days });
    await load(); onDone();
  };
  if (!rows.length) return null;
  return (
    <div className="card space-y-1">
      <div className="text-sm font-semibold">Solicitudes pendientes ({rows.length})</div>
      {rows.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-2 border-t border-slate-100 py-1 text-xs">
          <span><b>{r.tenant}</b> · {r.from_name} · {r.kind === "retention" ? `+${r.days} días de guardado` : r.kind}{r.message ? ` · ${r.message}` : ""}</span>
          <span className="ml-auto flex gap-2"><button className="btn-primary text-xs" onClick={() => void go(r, "approve")}>Aprobar</button><button className="btn-secondary text-xs" onClick={() => void go(r, "reject")}>Rechazar</button></span>
        </div>
      ))}
    </div>
  );
}

/** Anuncio para todas las contratas. */
function Announce() {
  const [text, setText] = useState("");
  const [level, setLevel] = useState("info");
  const [active, setActive] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => { api.get<{ text: string; level: string; active: boolean }>("/owner/announcement").then((r) => { setText(r.data.text); setLevel(r.data.level); setActive(r.data.active); }).catch(() => undefined); }, []);
  const go = async (retire: boolean) => {
    try { const r = await api.put<{ active: boolean }>("/owner/announcement", { text: retire ? "" : text, level, active: !retire }); setActive(r.data.active); if (retire) setText(""); setMsg(retire ? "Anuncio retirado." : "Anuncio publicado para todas las contratas."); }
    catch (e) { setMsg(apiErrorMessage(e, "No se pudo publicar.")); }
  };
  return (
    <div className="card space-y-2">
      <div className="text-sm font-semibold">Anuncio para todas las contratas {active && <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] text-emerald-700">publicado</span>}</div>
      <div className="flex flex-wrap items-center gap-2">
        <input className="input min-w-[200px] flex-1" maxLength={600} placeholder="Ej.: Mantenimiento el domingo de 2 a 4 a. m." value={text} onChange={(e) => setText(e.target.value)} />
        <select className="input w-32" value={level} onChange={(e) => setLevel(e.target.value)}><option value="info">Informativo</option><option value="warn">Aviso</option><option value="alert">Alerta</option></select>
        <button className="btn-primary text-xs" disabled={!text.trim()} onClick={() => void go(false)}>Publicar</button>
        {active && <button className="btn-secondary text-xs" onClick={() => void go(true)}>Retirar</button>}
      </div>
      {msg && <p className="text-xs text-slate-500">{msg}</p>}
    </div>
  );
}

/** Actividad de todas las contratas con buscador. */
function GlobalActivity({ tenants }: { tenants: Tenant[] }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<(Act & { tenant: string })[]>([]);
  const [q, setQ] = useState("");
  const [tid, setTid] = useState("");
  const load = useCallback(() => { api.get<(Act & { tenant: string })[]>("/owner/activity", { params: { q, tenant: tid, limit: 200 } }).then((r) => setRows(r.data)).catch(() => undefined); }, [q, tid]);
  useEffect(() => { if (!open) return; const t = window.setTimeout(load, 250); return () => window.clearTimeout(t); }, [open, load]);
  return (
    <div className="card space-y-2">
      <button className="flex w-full items-center justify-between text-left text-sm font-semibold" onClick={() => setOpen(!open)}>Actividad de todas las contratas<span className="text-xs font-normal text-slate-500">{open ? "ocultar" : "ver"}</span></button>
      {open && (
        <>
          <div className="flex flex-wrap gap-2">
            <input className="input min-w-[160px] flex-1" placeholder="Buscar usuario, acción o detalle…" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="input w-48" value={tid} onChange={(e) => setTid(e.target.value)}><option value="">Todas las contratas</option>{tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
            <button className="btn-secondary text-xs" onClick={load}>Actualizar</button>
          </div>
          {!rows.length && <p className="text-xs text-slate-400">Sin resultados.</p>}
          <ul className="max-h-72 overflow-y-auto text-xs">{rows.map((a) => <li key={a.id} className="border-t border-slate-100 py-0.5">{new Date(a.at).toLocaleString()} · <b>{a.tenant || "—"}</b> · {a.username} · {a.action} {a.detail}</li>)}</ul>
        </>
      )}
    </div>
  );
}

const FILTERS: [string, string][] = [["", "Todas"], ["activa", "Activas"], ["por_vencer", "Vencen en 7 días"], ["vencida", "Vencidas"], ["suspendida", "Suspendidas"]];

function exportCsv(rows: Tenant[]) {
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [["Contrata", "Estado", "Vence", "Días restantes", "Usuarios", "Clientes", "Guardado (días)"].map(esc).join(",")];
  for (const t of rows) lines.push([t.name, t.problem ? (t.active ? "Vencida" : "Suspendida") : "Activa", t.license_until || "Sin vencimiento", t.days_left == null ? "" : Math.floor(t.days_left), t.users, t.clients, t.retention_days || "siempre"].map(esc).join(","));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" }));
  a.download = `contratas-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export default function OwnerPage() {
  const [d, setD] = useState<Dash | null>(null);
  const [feats, setFeats] = useState<Feat[]>([]);
  const [edit, setEdit] = useState<Tenant | "new" | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [flt, setFlt] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    try {
      const [a, f] = await Promise.all([api.get<Dash>("/owner/dashboard"), api.get<Feat[]>("/owner/features")]);
      setD(a.data); setFeats(f.data); setErr("");
    } catch (e) { setErr(apiErrorMessage(e, "No se pudo cargar el panel.")); }
  }, []);
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 30000); return () => window.clearInterval(t); }, [load]);
  if (!d) return <div className="card text-sm">{err || <span className="inline-flex items-center gap-2"><Spinner />Cargando…</span>}</div>;
  const kind = (t: Tenant) => (t.problem ? (t.active ? "vencida" : "suspendida") : t.days_left != null && t.days_left <= 7 ? "por_vencer" : "activa");
  const rows = d.tenants.filter((t) => t.name.toLowerCase().includes(q.trim().toLowerCase()) && (!flt || kind(t) === flt));
  return (
    <div className="space-y-4">
      <h2 className="page-title">Panel del dueño</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        <Stat l="Contratas" v={d.contratas} /><Stat l="Activas" v={d.activas} tone="text-emerald-600" /><Stat l="Vencidas / suspendidas" v={d.vencidas} tone="text-red-600" />
        <Stat l="Vencen en 7 días" v={d.por_vencer} tone="text-amber-600" /><Stat l="Usuarios" v={d.usuarios} /><Stat l="Clientes" v={d.clientes} />
        <Stat l="Conectados 24 h" v={d.conectados_24h} /><Stat l="Acciones 24 h" v={d.actividad_24h} />
      </div>
      <Requests onDone={() => void load()} />
      <Announce />
      <div className="flex flex-wrap items-center gap-2">
        <input className="input max-w-xs" placeholder="Buscar contrata…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn-primary" onClick={() => setEdit("new")}>Nueva contrata</button>
        <button className="btn-secondary" onClick={() => exportCsv(rows)} title="Descarga la lista (Excel) con estado y vencimientos">Exportar lista</button>
        {err && <span className="text-sm text-red-600">{err}</span>}
      </div>
      <div className="flex flex-wrap gap-1.5 text-xs">
        {FILTERS.map(([k, l]) => <button key={k} className={`rounded-full border px-3 py-1 ${flt === k ? "border-sky-500 bg-sky-50 text-sky-700" : "border-slate-200"}`} onClick={() => setFlt(k)}>{l}</button>)}
      </div>
      {rows.map((t) => (
        <div key={t.id} className="card space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <button className="text-left" onClick={() => setOpen(open === t.id ? null : t.id)}>
              <span className="text-base font-semibold">{t.name}</span>
              <span className={`ml-2 rounded px-1.5 py-0.5 text-[11px] ${t.problem ? "bg-red-100 text-red-700" : "bg-emerald-100 text-emerald-700"}`}>{t.problem ? (t.active ? "Vencida" : "Suspendida") : "Activa"}</span>
            </button>
            <span className="text-xs text-slate-500">Vence: {fmt(t.license_until)}{t.days_left != null ? ` (${t.days_left < 0 ? "vencida" : t.days_left < 1 ? "menos de 1 día" : `${Math.ceil(t.days_left)} d`})` : ""}</span>
            <span className="text-xs text-slate-500">{t.users} usuarios · {t.clients} clientes · guarda {t.retention_days ? `${t.retention_days} d` : "siempre"} · {t.features === null ? "todas las funciones" : `${t.features.length} funciones`}</span>
            <span className="ml-auto flex gap-2"><button className="btn-secondary text-xs" onClick={() => setEdit(t)}>Editar</button>
              <button className="btn-secondary text-xs" onClick={() => setOpen(open === t.id ? null : t.id)}>{open === t.id ? "Cerrar" : "Abrir"}</button></span>
          </div>
          {open === t.id && <Detail t={t} onChanged={() => void load()} />}
        </div>
      ))}
      {!rows.length && <p className="text-sm text-slate-500">No hay contratas que coincidan.</p>}
      <GlobalActivity tenants={d.tenants} />
      {edit && <TenantForm t={edit === "new" ? null : edit} feats={feats} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load(); }} />}
    </div>
  );
}
