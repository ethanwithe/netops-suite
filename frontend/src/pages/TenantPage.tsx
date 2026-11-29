import { useCallback, useEffect, useState } from "react";
import { api, apiErrorMessage } from "../api/client";
import { useAuth } from "../store/auth";

interface Item { id: string; sot: string; nombre: string; expires: string; days_left: number }
interface Ret { retention_days: number; soon: number; next: string; items: Item[]; can_request: boolean }
interface Req { id: string; from_name: string; to_level: string; kind: string; days: number; message: string; status: string; answer: string; created_at: string }
const ST: Record<string, string> = { pending: "Pendiente", approved: "Aprobada", rejected: "Rechazada", forwarded: "Enviada al dueño" };

/** Mi contrata: tiempo de guardado, qué se borrará pronto y solicitudes de más tiempo. */
export default function TenantPage() {
  const { me } = useAuth();
  const [ret, setRet] = useState<Ret | null>(null);
  const [reqs, setReqs] = useState<Req[]>([]);
  const [days, setDays] = useState("30");
  const [kind, setKind] = useState("retention");
  const [msg, setMsg] = useState("");
  const [info, setInfo] = useState("");
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([api.get<Ret>("/tenant/retention"), api.get<Req[]>("/tenant/requests")]);
    setRet(a.data); setReqs(b.data);
  }, []);
  useEffect(() => { void load().catch(() => undefined); }, [load]);
  const send = async () => {
    setInfo("");
    try { await api.post("/tenant/requests", { kind, days: kind === "retention" ? parseInt(days) || 0 : 0, message: msg }); setMsg(""); setInfo("Solicitud enviada."); await load(); }
    catch (e) { setInfo(apiErrorMessage(e, "No se pudo enviar.")); }
  };
  const decide = async (r: Req, action: "forward" | "reject") => {
    try { await api.post(`/tenant/requests/${r.id}/decide`, { action }); await load(); } catch (e) { setInfo(apiErrorMessage(e, "No se pudo responder.")); }
  };
  if (!ret) return <div className="card text-sm">Cargando…</div>;
  const t = me?.tenant;
  return (
    <div className="space-y-4">
      <h2 className="page-title">{t?.name || "Mi contrata"}</h2>
      <div className="card space-y-1 text-sm">
        <div>Licencia: {t?.license_until ? `hasta ${new Date(t.license_until).toLocaleString()}` : "sin vencimiento"}</div>
        <div>Tus datos se guardan: {ret.retention_days ? `${ret.retention_days} días desde la última modificación` : "sin límite"}</div>
        {ret.soon > 0 && <div className="text-amber-700">Se borrarán pronto {ret.soon} cliente(s) con sus fotos y archivos.</div>}
      </div>
      {ret.items.length > 0 && (
        <div className="card text-sm">
          <div className="mb-1 font-semibold">Próximos a borrarse (5 días)</div>
          <ul className="text-xs">{ret.items.map((i) => <li key={i.id} className="border-t border-slate-100 py-0.5 dark:border-slate-800">SOT {i.sot} · {i.nombre || "(sin nombre)"} · {i.days_left <= 0 ? "se borra en la próxima revisión" : `en ${i.days_left} d`} ({new Date(i.expires).toLocaleDateString()})</li>)}</ul>
          <p className="mt-1 text-[11px] text-slate-500">Descarga lo que necesites antes de esa fecha. Trabajar en un cliente reinicia su tiempo.</p>
        </div>
      )}
      {ret.can_request ? (
        <div className="card space-y-2 text-sm">
          <div className="font-semibold">Solicitar más tiempo o funciones {me?.role === "admin" ? "(le llega a tu superadministrador)" : "(le llega al dueño de la aplicación)"}</div>
          <div className="flex flex-wrap items-center gap-2">
            <select className="input w-44" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="retention">Más tiempo de guardado</option><option value="feature">Más funciones</option><option value="other">Otra cosa</option>
            </select>
            {kind === "retention" && <label className="flex items-center gap-1">Días más <input className="input w-20" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} /></label>}
          </div>
          <textarea className="input" rows={2} placeholder="Motivo (opcional)" value={msg} onChange={(e) => setMsg(e.target.value)} />
          <div className="flex items-center gap-3"><button className="btn-primary" onClick={() => void send()}>Enviar solicitud</button>{info && <span className="text-xs text-slate-600">{info}</span>}</div>
        </div>
      ) : <div className="card text-xs text-slate-500">Si necesitas más tiempo de guardado, pídeselo a tu administrador.</div>}
      {reqs.length > 0 && (
        <div className="card text-sm">
          <div className="mb-1 font-semibold">Solicitudes</div>
          {reqs.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-2 border-t border-slate-100 py-1 text-xs dark:border-slate-800">
              <span>{new Date(r.created_at).toLocaleDateString()} · {r.from_name} · {r.kind === "retention" ? `+${r.days} días` : r.kind}{r.message ? ` · ${r.message}` : ""}</span>
              <span className="rounded bg-slate-100 px-1.5 dark:bg-slate-800">{ST[r.status] || r.status}</span>
              {me?.role === "superadmin" && r.status === "pending" && r.to_level === "superadmin" && (
                <span className="ml-auto flex gap-2"><button className="text-brand-600 hover:underline" onClick={() => void decide(r, "forward")}>Reenviar al dueño</button><button className="text-red-500 hover:underline" onClick={() => void decide(r, "reject")}>Rechazar</button></span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
