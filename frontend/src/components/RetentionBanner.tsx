import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { useAuth } from "../store/auth";

/** Aviso a 5 días de que se borrarán datos por el tiempo de guardado de la contrata. */
export default function RetentionBanner() {
  const { me } = useAuth();
  const [n, setN] = useState(0);
  const [next, setNext] = useState("");
  useEffect(() => {
    if (!me?.tenant || me.role === "owner") return;
    let alive = true;
    const run = () => api.get<{ soon: number; next: string }>("/tenant/retention").then((r) => { if (alive) { setN(r.data.soon); setNext(r.data.next); } }).catch(() => undefined);
    void run();
    const t = window.setInterval(run, 30 * 60 * 1000);
    return () => { alive = false; window.clearInterval(t); };
  }, [me?.id, me?.tenant, me?.role]);
  if (!n) return null;
  return (
    <div className="mx-4 mt-2 rounded border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
      {n} cliente(s) con sus fotos y archivos se borrarán desde el {new Date(next).toLocaleDateString()} por el tiempo de guardado. Descarga lo que necesites. <Link to="/contrata" className="underline">Ver detalle</Link>
    </div>
  );
}
