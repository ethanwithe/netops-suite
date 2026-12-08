import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useAuth } from "../store/auth";

interface Item { to?: string; url?: string; label: string; desc?: string }

/** Menú ≡ (tres rayitas): cuenta, panel, agenda y administración, fuera de la barra lateral de trabajo. */
export default function MainMenu() {
  const { me } = useAuth();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  if (!me) return null;

  const sections: { title: string; items: Item[] }[] = [
    {
      title: "Mi cuenta",
      items: [
        { to: "/panel", label: "Panel", desc: "Mis puntos y clientes" },
        { to: "/agenda", label: "Agenda", desc: "Recordatorios y tareas" },
        { to: "/perfil", label: "Mi perfil", desc: "Datos, foto y contraseña" },
        ...(me.role !== "owner" && me.tenant ? [{ to: "/contrata", label: "Mi contrata", desc: "Licencia y guardado de datos" }] : []),
        ...(me.role === "owner" ? [{ to: "/owner", label: "Panel del dueño", desc: "Contratas y licencias" }] : []),
        ...(me.tenant?.theme?.menu || []).map((m) => ({ url: m.url, label: `${m.label} ↗` })),
      ],
    },
    ...(me.is_admin ? [{
      title: "Administración",
      items: [
        { to: "/admin/usuarios", label: "Usuarios" },
        { to: "/admin/clientes", label: "Clientes de todos" },
        { to: "/admin/actividad", label: "Actividad" },
        { to: "/admin/reportes", label: "Reportes de Bit" },
        ...(me.role === "superadmin" ? [{ to: "/admin/nombres", label: "Nombres de la interfaz" }, { to: "/admin/sistema", label: "Sistema" }] : []),
      ],
    }] : []),
  ];
  const cls = (a: boolean) => `block rounded-md px-3 py-1.5 text-sm transition-colors ${a ? "bg-brand-600 text-white" : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"}`;

  return (
    <div className="relative">
      <button type="button" aria-label="Menú: panel, agenda, perfil y administración" aria-expanded={open} title="Menú"
        className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
        onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d={open ? "M6 6l12 12M18 6L6 18" : "M4 7h16M4 12h16M4 17h16"} />
        </svg>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} aria-hidden="true" />
          <div className="pop-mobile card !absolute right-0 z-40 mt-1 max-h-[80vh] w-72 max-w-[92vw] space-y-2 overflow-y-auto p-2">
            {sections.map((s) => (
              <div key={s.title}>
                <p className="px-3 pb-0.5 pt-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">{s.title}</p>
                {s.items.map((it) => it.url ? (
                  <a key={it.url} href={it.url} target="_blank" rel="noreferrer noopener" className={cls(false)}>{it.label}</a>
                ) : (
                  <NavLink key={it.to} to={it.to!} className={({ isActive }) => cls(isActive)}>
                    {it.label}
                    {it.desc && <span className="block text-[11px] font-normal opacity-60">{it.desc}</span>}
                  </NavLink>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
